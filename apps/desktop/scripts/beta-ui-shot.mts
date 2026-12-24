// Стенд «новый интерфейс поверх supervisor'а беты» в настоящем Electron (задача Н2, 22.12; общий переключатель — 24.12):
// Electron 45 под Xvfb (xvfb-run -a, --remote-debugging-port), изолированный HOME (без подключений и профилей владельца),
// окно — dev (vite :5173 из apps/desktop; поднят заранее или скриптом), пульт — сборка apps/web/dist в <webview>
// (app://perimeter). Бета — демо-сервер (packages/supervisor/scripts/demo-server.ts: настоящий WssServer + SessionManager,
// движок сценарный, без Claude Code и токенов), свой HOME. «Этот компьютер» — бета: с «новым интерфейсом» окно
// переключает транспорт на «порт» и запускает хаб-адаптер (main/beta-hub.mjs, настоящий hub-main.ts в режиме
// PERIMETER_UPSTREAM); для стенда хаб локальной среды направлен на демо-сервер (PERIMETER_BETA_UPSTREAM в окружении
// Electron — стендовый обход) — так пульт в webview показывает демо-сессии беты через настоящий адаптер в настоящем
// Electron. Стендовый VPS «Полигон (стенд)» — бета «без портов» на 127.0.0.1:1 (недоступен): под общим «новым» остаётся
// в старом со строкой в сайдбаре. Сценарий:
//   1. старый интерфейс: сайдбар беты, «Сессий нет»; «Настройки → Общие» — переключатель «Интерфейс: старый | новый»
//      (старый, подпись про «Стекло» и «без портов»); настройки «этого компьютера» — «бета | Perimeter v2» (два
//      варианта), транспорт «без портов» → снимки;
//   2. «Общие» → «новый»: транспорт → «порт» (прежний запомнан), supervisor перезапущен с ним (8791 слушает), хаб
//      «запущен · ws://127.0.0.1:8793», hello уровня 2 → ack, 6 сессий демо; ключ 'new'; подсказка — уведомлением один
//      раз (perimeter:beta-ui-hint); стендовый VPS «без портов» — ui old + uiBlocked, хаба нет → снимок «Общих»;
//   3. рабочая область — пульт в webview на хабе-адаптере (live = хаб, bridge=local&conn=local): список демо-сессий →
//      сессия «деплой на VPS» с карточкой разрешения → «Разрешить» → колонка «Изменения»/«Приложение» → терминал (echo)
//      → поиск → проекты → аккаунты → снимки;
//   4. сайдбар с активным стендовым VPS: «Этот компьютер: бета · новый UI · открыть пульт →» и «без портов — старый
//      интерфейс · настройки сервера →»; кнопка — на страницу сервера с пометкой (хаб пережил перезагрузку окна) → снимки;
//   5. «Общие» → «старый»: хаб «остановлен», порт свободен, транспорт вернулся, клиент live, строки «без портов» нет,
//      ключ 'old', прежний вид → снимок; снова «новый» → пульт, без второй подсказки → снимок;
//   6. миграция: ключ старым видом ({"local":"new"}) → перезагрузка → общий 'new', ключ переписан, хаб «запущен»;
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

type Target = { type: string; url: string; webSocketDebuggerUrl: string; title?: string };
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

/** Пульт в webview — своя цель CDP: evaluate, клики по центру элемента, печать, снимок. */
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
  async shot(name: string): Promise<void> {
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
    writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
    console.log('   guest shot', name);
  }
  /** Клик по центру первого элемента (селектор + подстрока текста) — настоящей мышью: пульт слушает pointer-события. */
  async click(sel: string, text?: string): Promise<void> {
    const pt = await this.ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => ${text === undefined ? 'true' : `(e.textContent ?? '').includes(${JSON.stringify(text)})`}); const el = els[0]; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`) as { x: number; y: number } | null;
    if (!pt) throw new Error(`в пульте нет элемента ${sel}${text ? ` с текстом «${text}»` : ''}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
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
  text(sel: string): Promise<string> { return this.ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '')`); }
  screen(): Promise<string> { return this.ev(`[...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\\n')`); }
  close(): void { this.cdp.close(); }
}

/** Клиент уровня 2 на настоящем сокете (как пульт): hello → ack, список сессий беты через хаб-адаптер. */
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
  spawnLog('electron', 'xvfb-run', ['-a', electron, 'apps/desktop', `--remote-debugging-port=${cdpPort}`], { env: { HOME: home, PERIMETER_DEV_URL: 'http://localhost:5173', PERIMETER_BETA_UPSTREAM: `ws://127.0.0.1:${demoPort}` }, detached: true });
  const mainWs = await until('Electron открыл CDP (главная страница)', async () => (await targets().catch(() => [])).find((t) => t.type === 'page' && !t.url.startsWith('app://'))?.webSocketDebuggerUrl, 60_000);
  cdp = await Cdp.connect(mainWs as string);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await sleep(2500);
  const str = async (js: string): Promise<string> => String(await evalIn(cdp!, js) ?? '');
  const shot = async (name: string): Promise<void> => {
    const r = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, name), Buffer.from(String(r['data']), 'base64'));
    console.log('shot', name);
  };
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
  /** Подсказка «первый раз» в журнале уведомлений: сколько записей с ключом. */
  const hintNotes = async (): Promise<number> => Number(await str(`JSON.parse(localStorage.getItem('perimeter:notifications') ?? '[]').filter((n) => n.key === 'beta-ui-hint').length`));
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
  await shot('beta-ui-1-old.png');
  await openGeneral();
  await until('«Общие»: переключатель «Интерфейс»', async () => (await generalUi()) !== '', 10_000);
  const generalText = await str(`document.querySelector('.spage')?.textContent || ''`);
  check('«Общие»: radiogroup «Интерфейс» — старый | новый, выбран старый, подпись про «Стекло» и «без портов»', (await generalUi()) === 'old' && (await str(`[...document.querySelectorAll('[role="radiogroup"][aria-label="Интерфейс"] [role="radio"]')].map((b) => b.textContent).join('|')`)) === 'старый|новый' && generalText.includes('пульт «Стекло» поверх каждого сервера и «этого компьютера»; серверы с транспортом «без портов» остаются в старом'), generalText.replace(/\s+/g, ' ').slice(0, 300));
  check('«Общие»: пикера интерфейса нет ни на странице сервера, ни у «этого компьютера» — выбор один, здесь', (await str(`document.querySelector('[role="radiogroup"][aria-label="Интерфейс"]') !== null`)) === 'true');
  await sleep(600);
  await shot('beta-ui-2-general-old.png');
  await openLocalSettings();
  const settingsText = await str(`document.querySelector('.spage')?.textContent || ''`);
  check('настройки «этого компьютера»: выбор «бета | Perimeter v2» (два варианта), выбрана бета, транспорт «без портов»; подсказка про общий переключатель', settingsText.includes('Запускать supervisor на этом компьютере') && (await str(`[...document.querySelectorAll('.conn-product [role="radio"]')].map((b) => b.textContent).join('|')`)) === 'бета|Perimeter v2' && settingsText.includes('общий переключатель в «Настройки → Общие»') && settingsText.includes('кадры по строкам процесса'), settingsText.replace(/\s+/g, ' ').slice(0, 300));
  check('на странице серверов нет пикера «Интерфейс»', (await str(`[...document.querySelectorAll('[role="radiogroup"]')].some((g) => g.getAttribute('aria-label') === 'Интерфейс')`)) === 'false');
  await shot('beta-ui-3-settings-old.png');

  // ─── 2. «Общие» → «новый» ───
  console.log('\n2. «Общие» → «новый»: транспорт → «порт», хаб-адаптер запущен на демо-сервер, подсказка один раз, VPS «без портов» — в старом');
  await openGeneral();
  await pickUi('новый');
  await until('хаб «запущен · ws://…»', async () => (await hubStatus()).startsWith('запущен · ws://'), 90_000);
  const hubView = (await evalIn(cdp!, `window.perimeterIPC.betaHubStatus('local')`)) as { status: string; wsUrl: string; hubPort: number; upstream: string };
  check('betaHubStatus: «запущен · ws://…», бета — демо-сервер (PERIMETER_BETA_UPSTREAM)', hubView.status.startsWith('запущен · ws://') && hubView.upstream === `ws://127.0.0.1:${demoPort}`, JSON.stringify(hubView));
  check(`порт хаба ${hubView.hubPort} слушает (процесс hub-main)`, (await listenerOf(hubView.hubPort)).includes('node') || (await portOpen(hubView.hubPort!)), await listenerOf(hubView.hubPort!));
  check('ключ интерфейса — "new" (один на всё)', (await ls('perimeter:beta-ui')) === 'new');
  check('транспорт локальной беты → «порт» (прежний «без портов» запомнан), supervisor перезапущен с ним', (await ls('perimeter:local-transport')) === 'tcp' && (await ls('perimeter:local-transport-saved')) === 'stdio');
  await until('supervisor беты «запущен» на порту 8791', async () => (await betaStatus()) === 'запущен' && (await portOpen(8791)), 60_000);
  check('локальный supervisor слушает 127.0.0.1:8791', await portOpen(8791));
  await until('«Общие»: интерфейс «новый»', async () => (await generalUi()) === 'new', 10_000);
  check('«Общие»: выбран «новый»', (await str(`document.querySelector('[role="radiogroup"][aria-label="Интерфейс"] [role="radio"][aria-checked="true"]')?.textContent`)) === 'новый');
  await until('подсказка в журнале уведомлений', async () => (await hintNotes()) === 1, 10_000);
  check('подсказка при первом включении — уведомление (perimeter:beta-ui-hint): «пульт открывается в рабочей области, «открыть пульт →» — в сайдбаре»', (await ls('perimeter:beta-ui-hint')) === 'on' && (await str(`JSON.parse(localStorage.getItem('perimeter:notifications') ?? '[]').find((n) => n.key === 'beta-ui-hint')?.title ?? ''`)) === 'Пульт — в рабочей области; «открыть пульт →» в сайдбаре', await str(`JSON.parse(localStorage.getItem('perimeter:notifications') ?? '[]').find((n) => n.key === 'beta-ui-hint')?.title ?? ''`));
  check('уведомления «связь оборвалась» о намеренно закрытом клиенте нет', !(await str(`localStorage.getItem('perimeter:notifications') ?? ''`)).includes('связь оборвалась'), (await str(`localStorage.getItem('perimeter:notifications') ?? ''`)).slice(0, 160));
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
  await sleep(800);
  await shot('beta-ui-4-general-new.png');
  await openLocalSettings();
  const newSettings = await str(`document.querySelector('.spage')?.textContent || ''`);
  check('настройки «этого компьютера»: по-прежнему «бета | Perimeter v2» (два), data-beta-ui new, подсказка про пульт', (await str(`[...document.querySelectorAll('.conn-product [role="radio"]')].map((b) => b.textContent).join('|')`)) === 'бета|Perimeter v2' && (await str(`document.querySelector('.conn-product')?.getAttribute('data-beta-ui')`)) === 'new' && newSettings.includes('новый пульт в рабочей области'));
  check('транспорт «порт», «без портов» выключен с подсказкой', (await str(`document.querySelector('.conn-transport:not(.conn-product) [role="radio"][aria-checked="true"]')?.textContent`)) === 'порт' && (await str(`document.querySelector('.conn-transport:not(.conn-product) [role="radio"][aria-checked="false"][disabled]')?.textContent`)) === 'без портов', await str(`[...document.querySelectorAll('.conn-transport:not(.conn-product) [role="radio"]')].map((b) => b.textContent + (b.disabled ? '(выкл)' : '')).join('|')`));
  check('подсказка: адаптеру нужен порт (ws://127.0.0.1:8791), на старом интерфейсе транспорт вернётся', newSettings.includes('адаптер подключается к supervisor’у по ws://127.0.0.1:8791') && newSettings.includes('транспорт вернётся прежним'), newSettings.replace(/\s+/g, ' ').slice(300, 700));
  await shot('beta-ui-5-settings-new.png');
  // данные хаба — в папке профиля окна
  const hubData = join(home, '.config', 'Perimeter', 'beta-hub', 'local');
  check('данные хаба: <userData>/beta-hub/local (feeds)', existsSync(join(hubData, 'feeds')), hubData);

  // ─── 3. пульт в webview на хабе-адаптере ───
  console.log('\n3. рабочая область: пульт v2 в webview на хабе-адаптере — демо-сессии беты');
  await evalIn(cdp!, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
  await sleep(800);
  const g = await consoleUp();
  try {
    const src = await str(`document.querySelector('webview')?.getAttribute('src') || ''`);
    check('адрес пульта: live — хаб-адаптер, server — имя записи, bridge=local&conn=local', src === `app://perimeter/index.html?live=${encodeURIComponent(hubView.wsUrl)}&server=${encodeURIComponent('Этот компьютер')}&bridge=local&conn=local&env=${encodeURIComponent('Этот компьютер')}`, src);
    check('раздел хранения persist:v2-local', (await str(`document.querySelector('webview')?.getAttribute('partition') || ''`)) === 'persist:v2-local');
    check('шапка: «Новый интерфейс · запущен · ws://…», без ssh, без «Запустить» (supervisor запущен)', (await str(`document.querySelector('.v2bar-status')?.textContent || ''`)).includes(`Новый интерфейс · запущен · ${hubView.wsUrl}`) && (await str(`document.querySelector('.v2bar .btn.primary')?.textContent || ''`)) === '');
    check('сайдбар беты в окне скрыт (пульт со своим сайдбаром занимает рабочую область)', (await str(`!!document.querySelector('.sidebar')`)) === 'false');
    await g.wait(`document.querySelectorAll('.side .srow').length >= 5`, 'сайдбар пульта: сессии беты', 20_000);
    const rows = (await g.ev(`[...document.querySelectorAll('.side .srow')].map((e) => (e.textContent ?? '').slice(0, 40))`)) as string[];
    check('пульт: список демо-сессий беты через адаптер', rows.length >= 5 && rows.some((r) => /деплой/.test(r)), rows.join(' | ').slice(0, 200));
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await sleep(700);
    await shot('beta-ui-6-console-list.png');

    // сессия «деплой на VPS»: карточка разрешения → «Разрешить»
    await g.click('.side .srow', 'деплой');
    await g.wait(`document.querySelector('.perm') !== null`, 'карточка разрешения сессии «деплой на VPS»', 30_000);
    const permText = (await g.text('.perm')).slice(0, 160);
    check('карточка разрешения из беты: инструмент и команда, кнопки', /Разрешить|Отклонить|разреш/.test(permText) && /rm -rf|Bash|npm|deploy/.test(permText), permText.replace(/\s+/g, ' ').slice(0, 120));
    await g.wait(`document.querySelector('[data-live="diff"]') !== null`, 'колонка: «Изменения» на данных беты', 30_000);
    const column = (await g.ev(`({ cards: [...document.querySelectorAll('[data-live="cards"] > section')].map((e) => e.getAttribute('aria-label')), diff: (document.querySelector('[data-live="diff"]')?.textContent ?? '').slice(0, 100) })`)) as { cards: string[]; diff: string };
    check('колонка из беты: «Изменения» (git.status) и «Приложение» (net.ports)', column.cards.includes('Изменения') && column.cards.includes('Приложение'), `${column.cards.join(',')} · git: ${column.diff.replace(/\s+/g, ' ').slice(0, 60)}`);
    await sleep(500);
    await shot('beta-ui-7-card.png');
    await g.click('.perm button', 'Разрешить');
    await g.wait(`document.querySelector('.perm') === null`, 'карточка разрешения ушла после «Разрешить»', 15_000);
    check('«Разрешить» → карточка ушла (ответ ушёл бете)', true);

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
    await shot('beta-ui-8-terminal.png');

    // поиск по ленте (журнал хаба-адаптера), проекты и аккаунты беты
    await g.click('.snav .sni', 'Поиск');
    await g.wait(`document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'idle' || document.querySelector('[aria-label="Поиск"]') !== null`, 'экран поиска', 20_000);
    await g.type('[aria-label="Поиск"]', 'деплой');
    await g.wait(`document.querySelectorAll('[data-live="hit"]').length >= 1 && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results'`, 'находки по «деплой»', 20_000);
    const hits = (await g.ev(`document.querySelectorAll('[data-live="hit"]').length`)) as number;
    check('поиск хаба находит демо-сессии беты', hits >= 1, `${hits} находок`);
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await sleep(400);
    await shot('beta-ui-9-search.png');
    await g.click('.spill');
    await g.wait(`[...document.querySelectorAll('.snav .sni')].some((e) => /Проекты/.test(e.textContent ?? ''))`, 'настройки пульта', 10_000);
    await g.click('.snav .sni', 'Проекты');
    await g.wait(`document.querySelectorAll('[data-project]').length >= 2`, 'проекты беты: perimeter, конвейер', 20_000);
    const projects = (await g.ev(`[...document.querySelectorAll('[data-project]')].map((e) => e.getAttribute('data-project') ?? (e.textContent ?? '').slice(0, 30))`)) as string[];
    check('проекты — беты (cmd:project.list)', projects.length >= 2, projects.join(','));
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await sleep(400);
    await shot('beta-ui-10-projects.png');
    await g.click('.snav .sni', 'Аккаунты и модели');
    await g.wait(`document.querySelectorAll('[data-live="account"]').length >= 2`, 'аккаунты беты', 20_000);
    const accounts = (await g.ev(`[...document.querySelectorAll('[data-live="account"]')].map((e) => e.getAttribute('data-account'))`)) as string[];
    check('аккаунты — беты (профили из hello)', accounts.includes('yan') && accounts.includes('zai'), accounts.join(','));
    await sleep(600);
    await shot('beta-ui-11-accounts.png');
  } finally { g.close(); }

  // ─── 4. сайдбар: активная среда — стендовый VPS «без портов» ───
  console.log('\n4. сайдбар со стендовым VPS «без портов»: строка «без портов — старый интерфейс» + кнопка в настройки сервера');
  await evalIn(cdp!, `localStorage.setItem('perimeter:env', window.__connections.list.find((c) => c.kind === 'vps')?.id ?? 'vps'); 'ok'`);
  await cdp.send('Page.reload');
  await sleep(1200);
  const offlineRows = (): Promise<string> => str(`[...document.querySelectorAll('.env-offline')].map((e) => e.textContent).join(' | ')`);
  await until('сайдбар со строкой «без портов — старый интерфейс»', async () => (await offlineRows()).includes('без портов — старый интерфейс'), 15_000);
  await until('хаб снова «запущен» (пережил перезагрузку окна: окно зовёт startBetaHub — один запуск за раз)', async () => (await hubStatus()).startsWith('запущен · ws://'), 30_000);
  const row = await offlineRows();
  check('сайдбар: «Этот компьютер: бета · новый UI · открыть пульт →» и ««Полигон (стенд)»: без портов — старый интерфейс · настройки сервера →»', row.includes('бета · новый UI') && row.includes('открыть пульт →') && row.includes('без портов — старый интерфейс') && row.includes('настройки сервера →'), row);
  check('строке «без портов» — подсказка «переключите транспорт на «порт» в настройках сервера»', (await str(`document.querySelector('.env-stdio-old .env-off')?.getAttribute('data-tip') ?? ''`)).includes('переключите транспорт на «порт» в настройках сервера'));
  check('хаб для VPS «без портов» так и не запускался', (await vpsHub()) === 'не запущен', await vpsHub());
  await sleep(1200);
  await shot('beta-ui-12-sidebar.png');
  // кнопка — на страницу сервера с пометкой
  await evalIn(cdp!, `document.querySelector('.env-stdio-old .link-btn').click(); 'ok'`);
  await until('страница сервера с пометкой «без портов»', async () => (await str(`document.querySelector('.sv-detail [data-beta-ui-blocked="stdio"]')?.textContent ?? ''`)) !== '', 10_000);
  const blockedNote = await str(`document.querySelector('.sv-detail [data-beta-ui-blocked="stdio"]')?.textContent ?? ''`); // не строка сайдбара — у неё тот же атрибут
  const stdioTransport = await str(`document.querySelector('.sv-detail .conn-transport [role="radio"][aria-checked="true"]')?.textContent ?? ''`);
  check('кнопка ведёт в настройки сервера: пометка «остаётся в старом … переключите транспорт на «порт»», транспорт — «без портов»', blockedNote.includes('остаётся в старом') && blockedNote.includes('Переключите транспорт на «порт»') && stdioTransport === 'без портов', `${blockedNote.slice(0, 120)} · транспорт: «${stdioTransport}»`);
  check('на странице «без портов» под общим «новым» оба транспорта доступны (нет disabled)', (await str(`document.querySelector('.sv-detail .conn-transport [role="radio"][disabled]') !== null`)) === 'false');
  await sleep(600);
  await shot('beta-ui-13-server-stdio.png');

  // ─── 5. «старый» → всё вернулось; снова «новый» → пульт ───
  console.log('\n5. «Общие» → «старый»: хаб остановлен, транспорт вернулся, строк «без портов» нет; снова «новый» — пульт без второй подсказки');
  await openGeneral();
  await pickUi('старый');
  await until('хаб «остановлен»', async () => (await hubStatus()) === 'остановлен', 15_000);
  check('хаб-адаптер остановлен, порт свободен', (await hubStatus()) === 'остановлен' && !(await portOpen(hubView.hubPort!)), `${hubView.hubPort}: ${await listenerOf(hubView.hubPort!)}`);
  check('ключ интерфейса — "old"', (await ls('perimeter:beta-ui')) === 'old');
  check('транспорт вернулся: «без портов», запомненный убран', (await ls('perimeter:local-transport')) === 'stdio' && (await ls('perimeter:local-transport-saved')) === 'null');
  await until('supervisor беты «запущен» (снова stdio) и порт 8791 свободен', async () => (await betaStatus()) === 'запущен' && !(await portOpen(8791)), 60_000);
  await until('«Общие»: интерфейс «старый»', async () => (await generalUi()) === 'old', 10_000);
  const backList = await str(`JSON.stringify(window.__connections.list.map((c) => c.id + ':' + (c.ui ?? '-') + ':' + (c.uiBlocked ? 'blocked' : '') + ':' + (c.hub ? 'hub' : '-')))`);
  check('записи: local ui old без вида хаба, VPS ui old без пометки', backList.includes('"local:old::-') && /"c-[a-z0-9]+:old::-/.test(backList), backList);
  await sleep(600);
  await shot('beta-ui-14-general-old-again.png');
  await evalIn(cdp!, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
  await sleep(800);
  await until('клиент беты снова live', async () => (await str(`window.__perimeterEnvs.get('local').status`)) === 'live', 30_000);
  check('старый интерфейс: сайдбар беты, webview нет, строки «без портов» нет (VPS — обычная «нет связи»)', (await str(`!!document.querySelector('.sidebar')`)) === 'true' && (await str(`!!document.querySelector('webview')`)) === 'false' && (await str(`!!document.querySelector('.env-stdio-old')`)) === 'false' && (await offlineRows()).includes('нет связи'), await offlineRows());
  await sleep(800);
  await shot('beta-ui-15-old-again.png');
  // активная среда — снова «Этот компьютер» (иначе пульт в рабочей области не откроется: VPS «без портов» — старый UI)
  await evalIn(cdp!, `localStorage.setItem('perimeter:env','local'); 'ok'`);
  await cdp.send('Page.reload');
  await sleep(1000);
  await until('клиент беты live после перезагрузки (старый интерфейс)', async () => (await str(`window.__perimeterEnvs.get('local').status`)) === 'live', 30_000);
  check('хаб после перезагрузки окна не поднялся (общий «старый»: окно его не зовёт)', (await hubStatus()) === 'остановлен' && !(await portOpen(8793)), await hubStatus());
  await openGeneral();
  await pickUi('новый');
  await until('снова «запущен · ws://…»', async () => (await hubStatus()).startsWith('запущен · ws://'), 90_000);
  const hub2 = (await evalIn(cdp!, `window.perimeterIPC.betaHubStatus('local')`)) as { wsUrl: string; hubPort: number };
  check('снова «запущен» (порт тот же — освободился)', hub2.wsUrl === hubView.wsUrl, `${hubView.wsUrl} → ${hub2.wsUrl}`);
  check('второй раз — подсказки нет (в журнале по-прежнему одна запись с этим ключом)', (await hintNotes()) === 1 && (await ls('perimeter:beta-ui-hint')) === 'on');
  await evalIn(cdp!, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
  await sleep(800);
  const g2 = await consoleUp();
  g2.close();
  check('пульт снова открыт на хабе-адаптере с демо-сессиями', true);
  await sleep(1500);
  await shot('beta-ui-16-new-again.png');

  // ─── 6. миграция со старого вида ключа (карта по средам) ───
  console.log('\n6. миграция: ключ старым видом {"local":"new"} → общий «новый»');
  await evalIn(cdp!, `localStorage.setItem('perimeter:beta-ui', JSON.stringify({ local: 'new', 'c-x': 'old' })); 'ok'`);
  await cdp.send('Page.reload');
  await sleep(1200);
  await until('ключ переписан новым видом: "new"', async () => (await ls('perimeter:beta-ui')) === 'new', 15_000);
  check('старый вид ключа (карта по средам, хоть у одной «новый») → общий "new", ключ переписан', (await ls('perimeter:beta-ui')) === 'new');
  await until('хаб «запущен» после перезагрузки (ui new из мигрировавшего ключа)', async () => (await hubStatus()).startsWith('запущен · ws://'), 30_000);
  check('запись local: ui new после миграции', (await str(`window.__connections.get('local')?.ui`)) === 'new');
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
  await openGeneral();
  check('«Общие» после миграции на «старый»: выбран старый', (await generalUi()) === 'old');
} catch (e) {
  check('прогон', false, String((e as Error).message).slice(0, 300));
  if (cdp) { try { const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, 'beta-ui-fail.png'), Buffer.from(String(r['data']), 'base64')); } catch { /* уже */ } }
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
